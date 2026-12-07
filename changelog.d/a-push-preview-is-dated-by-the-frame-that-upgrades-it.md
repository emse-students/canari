### Fixed - a direct conversation's red badge no longer comes back at every launch on iOS

A message that reached the iPhone as a banner was stored undated, and the frame that later replaced it with the real body did not give it its server time. An undated row can never be covered by a read mark, so opening the conversation cleared the badge only until the next launch. The upgrading frame now dates the row, and the boot census names the conversations that carry a badge ([the mechanism](docs/wiki/frontend/modules/chat.md#an-undated-push-preview-held-a-badge-through-every-open-2026-12-07)).
