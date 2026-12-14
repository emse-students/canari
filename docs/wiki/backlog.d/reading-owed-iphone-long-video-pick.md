## P2 - Reading owed - iPhone long video pick

target: 1.10.3
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench iPhone 12 signed in on dev with the alpha installed, a 3+ minute 4K60 video in the library
reading-procedure: in the post composer pick the video from the library; PASS = the composer shows "Préparation de la sélection…" then the compression percentage, the video attaches and uploads, the WebContent process survives (no page reboot), and the in-app log holds the INFO lines (pick start, paths returned, native size and duration, compression start and end); note how long the system copy takes with `.current` against the 2m16s measured before.

**Built** (this pull request, [mobile](../frontend/mobile.md#a-picked-file-never-crosses-into-the-webview-whole-ios-2026-12-14)): a picked file is a handle read by 8 MiB ranges, a video over the upload ceiling is encoded from them at pick time, `preferredAssetRepresentationMode = .current`, the composer shows the preparation, and the cache is swept at page load. The Swift change is verified by compiling in CI only.

**The reading, on the bench iPhone 12 with the alpha installed.** The defect was measured on 1.10.2: a 3:36 4K60 HEVC video (about 1.8 GB) lost the page. Pick the same kind of video in the post composer, wait for it to attach, publish, and read the in-app log. Closes when it attaches, compresses and uploads with the WebContent alive; delete this entry the day it does.
