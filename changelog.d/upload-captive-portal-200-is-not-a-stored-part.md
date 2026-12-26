### Fixed - a captive portal's page no longer counts as an uploaded part

On a hotel or campus login page, an upload part or chunk answered `200 text/html` was recorded as stored and the send then failed far from the cause; now it is read as no answer, the session is kept and the part is sent again ([media upload sessions](docs/wiki/services/media-streaming-upload.md#a-2xx-that-is-not-the-api-stored-nothing-captive-portal-2026-12-25)).
