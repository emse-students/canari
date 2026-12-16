### Fixed - the iPhone log reader no longer hides the first line of a chunk or doubles its last

`tools/ios-device/applog.mjs` dropped the first line of every stored chunk (so a one-line chunk, such as the last line handed over on leave, vanished) and left key bytes on the last one, so the spill merge added it twice. The app's fold was right; the decode moved to a tested module ([readme](tools/ios-device/README.md)).
