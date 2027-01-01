## P2 - Reading owed - group pictures: the encrypted picture on both phones, and the iPhone header pill

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in, open a named group that has a picture: the glass pill shows the picture (light and dark) beside the name, and so does the list row; a named group with no picture and an unnamed group are unchanged. On the Mi 9T, the same named group shows its picture in the chat header. THE SAME SITTING READS THE ENCRYPTED PICTURE: set a new picture on that group from a second account on the web. The Mi 9T shows it in the list and the header, and a message received with the app closed shows it in the notification circle; add a third account to the group, which sees the picture; `GET /api/media/public/<id>` of the stored id is refused; sign out on the Mi 9T and no `sealedgroup_` file is left under the app `files` directory. PASS on all deletes this entry. A list row falling back to initials while the picture exists means the media server refused CORS for the WebView origin (the image failed in CORS mode): read the response headers of one public media URL.

Group pictures are encrypted since `1.12.6-alpha.1` ([sealed group pictures](../protocols/sealed-group-pictures.md)); the privacy policy and [what the server sees](../../user-guide/ce-que-voit-le-serveur.md) say it. The native half (the decrypted picture handed to Android) was only compiled in CI.

Read on `1.11.2-alpha.1` (twice, readings): the glass pill of a NAMED group with a picture drew only the name. **Cause found:** `GroupAvatar` hands its `<img>` the public media URL, which on the native apps is another origin; `avatarBitmap.ts` refuses a photo the canvas may not read (it would taint it) and so rasterised nothing. An unnamed group draws member faces (blob URLs), which is why only the named case failed.

**The fix is at the image, with no second request:** `GroupAvatar`'s `<img>` now carries `crossorigin="anonymous"`, so it loads only in CORS mode (media-service allows the WebView origins) and its pixels are clean; `avatarBitmap.ts` draws a loaded CORS-mode image as it is. A `fetch` of the same URL was rejected as a design: the `<img>` loaded it without an `Origin` header, so the HTTP cache could answer the fetch from an entry with no `Access-Control-Allow-Origin`, and the WebView's own `fetch` (this read is kept native, `shouldUseNativeFetch`) would refuse it. Tests: `avatarBitmap.test.ts` and `GroupAvatar.crossorigin.svelte.test.ts`; each fails without its half.
