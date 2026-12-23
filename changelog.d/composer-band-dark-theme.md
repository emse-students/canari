### Fixed - in dark theme, the conversation no longer shows through the composer and the GIF picker

A dark-theme rule from May still made the band behind the composer transparent, so messages passed behind the text field and showed between the GIF picker's tiles. The band now takes the thread's own ground in both themes, and a test refuses any rule that would make it transparent again ([composer band](frontend/src/lib/styles/composerBand.test.ts)).
