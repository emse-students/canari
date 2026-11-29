### Changed - chat photos leave at 1600 px by default, with an HD switch before sending

A photo sent in a conversation is now resized to 1600 px at quality 0.85 (a 12 MP phone photo goes from about 1.1 MB to about 0.35 MB), like WhatsApp and Signal; an "HD" switch in the attachment preview keeps the 2560 px format for that send ([chat](docs/wiki/frontend/modules/chat.md#chat-photos-are-sent-at-1600-px-with-an-hd-switch-2026-11-29)).

### Fixed - a photo sent as it is no longer carries its GPS position

A photo small enough to leave unchanged went out with its EXIF (location, device, time); it is now stripped without re-encoding, the orientation kept ([chat](docs/wiki/frontend/modules/chat.md#a-photo-kept-as-it-is-leaves-without-its-metadata-2026-11-29)).
