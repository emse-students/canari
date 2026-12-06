### Fixed - MiGallery profile photos failed in Canari for 18 minutes on 2026-12-06 (16:14 to 16:32 UTC)

The one MiGallery API key that avatars (core-service) and album previews (chat-delivery) share was narrowed to "preview" without checking its other use, so 595 avatar fetches got a 403, seen as 502 by clients; it was reverted at 16:32 and, a 403 never being cached, recovery was immediate. The follow-up is one key per purpose ([the avatar proxy](docs/wiki/services/core-service.md#the-avatar-proxy)).
