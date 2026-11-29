### Changed - chat photos leave at 1600 px by default, with an HD switch before sending

A photo sent in a conversation is now resized to 1600 px at quality 0.85 (a 12 MP phone photo goes from about 1.1 MB to about 0.35 MB), like WhatsApp and Signal; an "HD" switch in the attachment preview keeps the 2560 px format for that send ([chat](docs/wiki/frontend/modules/chat.md#chat-photos-are-sent-at-1600-px-with-an-hd-switch-2026-11-29)).

### Fixed - a photo never leaves with its GPS position: it is always re-encoded, or refused

A photo small enough to be sent unchanged went out with its EXIF (location, device, time). Every picture is now re-encoded through the canvas (WebP, or the smaller of WebP and JPEG), which keeps no metadata; a format this phone cannot re-encode (HEIC on Android) is refused with a notice instead of being sent whole; GIFs are kept as they are ([chat](docs/wiki/frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29)).

### Fixed - iPhone photos could not be encoded as WebP, and the picture format is read from its bytes

WebKit (iOS) answers a PNG when asked for a WebP, so a photo the old code judged "smaller" could leave as a PNG labelled WebP (a 24 MP camera photo resized to 1600 px is 3.9 MB as a PNG, against 0.35 MB as a WebP); a candidate now counts as WebP only if the engine really produced one, and JPEG is tried otherwise. Pictures are recognised by their bytes, not their label, GIFs are cleaned of their XMP and comments, and a video still carries its metadata until the 720p work ([chat](docs/wiki/frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29)).
