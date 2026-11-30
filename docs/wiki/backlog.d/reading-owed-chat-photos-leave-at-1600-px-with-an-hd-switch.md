## Reading owed - chat photos leave at 1600 px, the HD switch keeps the large format, and a picture is always re-encoded

target: 1.8.4

Built in #4226 ([chat](../frontend/modules/chat.md#chat-photos-are-sent-at-1600-px-with-an-hd-switch-2026-11-29);
owner decision of 2026-11-29). On the first `1.8.4` alpha: (1) iPhone: a camera photo sent with the
switch off arrives at about 1600 px, with it on at about 2560 px; a WebP picked on the iPhone (WebKit
cannot encode WebP) leaves as PNG or JPEG by the documented rule; (2) Android: a HEIC the WebView cannot
decode is refused with its notice, never sent as it is; (3) a real animated GIF arrives animated; (4)
the HD switch is offered for photos only, never for a GIF. Passes on both phones.
