## Reading owed - viewers fill the screen without cropping

target: 1.10.3
reading-bucket: D
reading-when: next-alpha
reading-procedure: on the Mi 9T, open a small photo (a 320x240 one) and a small video in the conversation viewer and in a post viewer, then a CanaReel whose clip is not 9:16. PASS = each touches the screen edges with no crop and at most two bars; double-tap zoom and swipe-down dismiss still work.

Built (owner, 2026-12-14, "Agrandir partout"): every full-screen viewer sizes its media to the whole box with `object-contain`, so a small image or clip is scaled up; CanaReels no longer crops. See [media-frame](../frontend/media-frame.md#8-full-screen-viewers-contain-and-upscale-never-crop-owner-2026-12-14-agrandir-partout). Measured in a browser only (320x240 media: element 1000x700 in a 1000x700 viewport, 400x900 in a portrait one); the phone reading is what closes this entry.
